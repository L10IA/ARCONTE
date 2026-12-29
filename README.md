<p align="center"><img src="docs/assets/arconte.svg" alt="" width="84"></p>
<h1 align="center">ARCONTE</h1>
<p align="center">Tus agentes de IA, juntos en el mismo proyecto. Aplicación gratuita y de código abierto para Windows.</p>
<p align="center"><strong>Español</strong> · <a href="README.en.md">English</a></p>
<p align="center">
  <a href="https://github.com/L10IA/ARCONTE/releases/latest">Descargar</a> ·
  <a href="https://getarconte.com/">Web y vídeo</a> ·
  <a href="docs/manual/README.md">Manual</a> ·
  <a href="https://getarconte.com/blog/">Guías</a>
</p>

![Chat en equipo de ARCONTE con Claude Code, Codex y OpenCode trabajando a la vez en un sitio web](docs/assets/equipo-es.webp)

Si ya usas Claude Code o Codex, ARCONTE te deja ponerlos a trabajar a la vez en la misma carpeta sin que se pisen los archivos. Escribes un encargo, cada agente hace su parte en una copia propia y ARCONTE une los cambios en tu proyecto. Tú decides qué se queda.

## Qué puedes hacer

- **Trabajar en equipo.** Reúne hasta ocho agentes de Claude Code, Codex, Antigravity y OpenCode en un chat. Puedes repetir cliente con modelos distintos.
- **Unir y deshacer.** ARCONTE puede pasar tus pruebas antes de unir cada parte. Con **Deshacer** retiras lo que hizo un agente y conservas lo demás.
- **Diseñar en LIENZO.** Los agentes dibujan en el mismo documento que tú editas. Tu botón de deshacer solo afecta a tus cambios.
- **Ampliar en FORJA.** Revisa skills, plugins y servidores MCP antes de instalarlos y elige en qué proyectos se usan.
- **Pedir una segunda revisión.** Reparte una lectura entre varios agentes y deja que otro, que no participó, compruebe sus informes.

![Diseño de una portada en LIENZO con dos agentes](docs/assets/lienzo-es.webp)

El cuadro ámbar del logotipo te dice cómo va todo. Late mientras hay agentes trabajando y se detiene, con contorno, cuando necesitan una decisión tuya.

## Instalar

Necesitas Windows 11 de 64 bits y al menos un cliente con tu propia sesión, como Claude Code o Codex, o una conexión por API. No lo hemos probado en Windows 10.

1. Descarga `ARCONTE-Setup-x64.exe` de la [última versión](https://github.com/L10IA/ARCONTE/releases/latest).
2. Abre PowerShell en la carpeta de descargas y compara la huella con la que figura en esa versión.

   ```powershell
   Get-FileHash -Algorithm SHA256 .\ARCONTE-Setup-x64.exe
   ```

3. Ejecuta el instalador. Se instala en tu usuario y no pide permisos de administrador.

> [!IMPORTANT]
> **Windows mostrará un aviso.** ARCONTE 1.0 todavía no lleva firma digital y SmartScreen lo indicará con «Windows protegió su PC». Si la huella coincide, pulsa **Más información** y **Ejecutar de todas formas**. Si no coincide, borra el archivo. No hace falta desactivar ninguna protección. Con el **Control inteligente de aplicaciones** activado, Windows puede bloquear el instalador sin ofrecerte esa opción. En ese caso, espera a la versión firmada. Lee [nuestra política de firma](docs/CODE_SIGNING_POLICY.md).

## Tu primer trabajo en equipo

1. Abre **Chat directo**, elige una carpeta y pulsa **En equipo**.
2. Añade a Claude Code y a Codex. El primero de la lista reparte el trabajo.
3. Escribe el encargo, por ejemplo «Corrige el formulario de contacto y escribe sus pruebas», y pulsa **Empezar**.
4. Responde a los permisos que te pidan y revisa el resultado en **Cambios**.

Empieza con un proyecto guardado en Git o con una copia. La guía completa está en [Trabajar con varios agentes](docs/manual/04-encargos-permisos-y-tareas.md#trabajar-con-varios-agentes-en-un-mismo-chat).

## Antes de empezar, ten en cuenta

- ARCONTE es gratis. Cada agente consume la cuota o el saldo de tu propia cuenta con su proveedor.
- Las órdenes que autorizas se ejecutan con tu usuario de Windows y pueden llegar a otras carpetas. Codex puede leer archivos fuera del proyecto.
- La unión es tan segura como tus pruebas. Si el proyecto no las tiene, revisa los cambios.
- Desde la 1.0.1, ARCONTE puede buscar versiones nuevas y actualizarse con un clic. Te pregunta antes de conectarse. Si tienes la 1.0.0, [instala la 1.0.1 encima](docs/releases/1.0.1.md#pasar-de-la-100-a-la-101).

Los [límites conocidos de la 1.0](docs/releases/1.0.0.md#límites-conocidos) están en las notas de la versión.

## Privacidad

ARCONTE guarda tus proyectos y conversaciones en tu equipo y no incluye telemetría. Lo que envías a un agente llega a su proveedor, con sus condiciones. Consulta [qué datos salen de tu equipo y cuándo](docs/PRIVACY.md).

## Compilar desde el código

Necesitas Node.js 24.14 o posterior.

```sh
npm ci
npm run dev
```

| Comando | Uso |
| --- | --- |
| `npm run check` | Comprobar los tipos. |
| `npm run test:integration` | Ejecutar las pruebas de integración. |
| `npm run test:e2e` | Compilar y recorrer la interfaz con Playwright. |
| `npm run package:win` | Construir el instalador. Requiere Windows y las herramientas de C++ de Visual Studio. |

Define `ARCONTE_DATA_DIR` con una carpeta de pruebas para no mezclar datos con tu instalación.

| Carpeta | Contenido |
| --- | --- |
| [apps/desktop](apps/desktop/src) | Aplicación de Electron y vistas en React |
| [packages/core](packages/core/src) | Proyectos, memoria, permisos, unión de copias y FORJA |
| [packages/agents](packages/agents/src) | Adaptadores de cada cliente |
| [packages/contracts](packages/contracts/src) | Tipos compartidos |
| [packages/storage](packages/storage/src) | Datos en SQLite |
| [packages/mcp-bridges](packages/mcp-bridges/README.md) | Puentes MCP locales |
| [packages/arconte-bar](packages/arconte-bar) | Barra opcional para Windows en C++20 |
| [tests](tests) | Integración, interfaz e instalador |

## Participar

Lee [cómo contribuir](CONTRIBUTING.md). Para comunicar un fallo de seguridad, usa el canal privado que explica [SECURITY.md](SECURITY.md).

ARCONTE se publica con la [licencia MIT](LICENSE). Las dependencias conservan [sus propias licencias](THIRD-PARTY-NOTICES.md). Claude Code, Codex, Antigravity y OpenCode son productos de sus respectivos titulares. ARCONTE es un proyecto independiente.
