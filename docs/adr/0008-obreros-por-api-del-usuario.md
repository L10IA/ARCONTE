# ADR 0008 · Obreros por API con llaves del usuario

**Estado** — Aprobada el 28 de noviembre de 2026.

## Contexto

ARCONTE trabaja con agentes CLI y cuentas de suscripción. La [matriz de capacidades](../specs/capability-matrix.md) registra las sondas sin API keys facturadas, y la decisión D4 de la Ola UI-1 retiró de la Barra una llamada directa a `api.openai.com` con su llave. Los agentes que desarrollan ARCONTE ya usan obreros de NVIDIA NIM con una llave personal, mediante un servidor MCP que vive fuera del repositorio. El propietario del proyecto propuso que el usuario final pueda sumar obreros de modelos por API a una jerarquía que él mismo configure, para ahorrar cuota de los agentes caros.

## Decisión

ARCONTE admite **conexiones por API que crea el usuario** con su propia llave, contra endpoints compatibles con la API de chat de OpenAI o servidores locales. El producto no incluye llaves, conexiones activas ni modelos preconfigurados. Los modelos de esas conexiones solo ocupan puestos de una jerarquía de equipo, sin herramientas, y sus salidas son propuestas que se aplican con el broker de permisos.

- Las llaves se cifran con `safeStorage` y solo las usa el proceso principal. Nunca llegan al renderer, registros, diagnósticos, respaldos ni a la Barra.
- Cada conexión tiene un único host de destino. Se exige HTTPS, salvo en loopback.
- D4 se mantiene: la Barra no hace llamadas de API. Las API solo entran por conexiones del usuario dentro de Desktop.
- El puente MCP `workers-local` vive en el repositorio y no se distribuye en el instalador hasta que la interfaz de conexiones esté integrada.

Detalle completo en [Equipos personalizables y obreros por API](../specs/equipos-personalizables.md).

## Consecuencias

El usuario puede repartir trabajo entre su suscripción y sus propias API, o modelos locales, y ver cuánto gasta cada nivel. ARCONTE pasa a guardar secretos, lo que exige pruebas de no filtración en cada destino de datos y nuevas reglas en la puerta de privacidad de la distribución. El costo de las llamadas por API corresponde a la cuenta del usuario, y la interfaz lo dice antes de la primera llamada a cada destino. La matriz de capacidades añadirá filas para las conexiones por API cuando haya sondas con cuentas de prueba del usuario.
