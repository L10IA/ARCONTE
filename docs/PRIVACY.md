# Privacidad de ARCONTE

[English](PRIVACY.en.md) · Vigente desde la versión 1.0.1

**ARCONTE no transfiere información a otros sistemas conectados a la red salvo que lo pida la persona que lo instala o lo usa.** No incluye telemetría, analíticas ni informes automáticos de errores. Tampoco necesita una cuenta de ARCONTE.

## Qué se guarda en tu equipo

Proyectos, conversaciones, tareas, permisos, diseños y preferencias quedan en tu perfil de Windows, en `%LOCALAPPDATA%\ARCONTE`. Las claves de API que añadas y los borradores del chat se cifran con la protección de datos de Windows, ligada a tu usuario. Si guardas trabajo en una carpeta sincronizada, la sincronizará el servicio que hayas elegido.

Al desinstalar ARCONTE, tus datos se conservan. Para borrarlos, elimina esa carpeta después de desinstalar.

## Qué sale de tu equipo y cuándo

| Destino | Cuándo | Qué se envía |
| --- | --- | --- |
| Proveedor del agente que elijas, a través de su cliente (Claude Code, Codex, Antigravity, OpenCode y otros compatibles) | Cuando envías un mensaje o autorizas un encargo | Tu mensaje, el contexto que apruebas y lo que el agente lea del proyecto |
| Modelo conectado por API | Cuando autorizas una consulta | El texto aprobado, con tu propia clave |
| Servidores MCP que conectes | Cuando los usas o un agente los usa con tu permiso | Los datos de esa petición |
| Conectores de LIENZO (Figma, Canva, Higgsfield y ElevenLabs) | Cuando los conectas e importas o generas algo | Tu autorización y los datos de esa petición |
| Barra ARCONTE, componente opcional | Si activas esa función | La consulta de tu uso a Anthropic con tu sesión de Claude Code, la lectura de tu calendario de Google con el enlace privado que pegues y la descarga de una imagen cuando pegas su enlace |
| GitHub, para buscar versiones nuevas | Si aceptas la búsqueda diaria, pulsas **Buscar ahora** o pulsas **Actualizar** | La petición del aviso de versión y, al actualizar, la del instalador. GitHub ve tu dirección IP. No se envían cookies, identificadores ni datos de tus proyectos |

Cada cliente es un programa independiente y aplica las condiciones, la conservación de datos y la telemetría de su proveedor. ARCONTE no puede cambiar eso. Consulta sus políticas antes de usar información sensible.

Un agente puede ejecutar órdenes que se conecten a internet si se lo permites. Codex puede leer archivos de tu equipo fuera de la carpeta del proyecto.

## Al buscar versiones nuevas

ARCONTE te pregunta una vez y no busca nada hasta que respondas. Puedes cambiar tu respuesta en **Configuración → Actualizaciones**. Nada se descarga ni se instala sin que lo pulses.

## Al descargar

GitHub entrega el instalador y aplica [su declaración de privacidad](https://docs.github.com/es/site-policy/privacy-policies/github-general-privacy-statement). La privacidad de la web se explica en [getarconte.com](https://getarconte.com/).

## Dudas y cambios

Los cambios de este documento quedan en el historial del repositorio. Para preguntar, usa la [página de contacto](https://getarconte.com/contacto/).
