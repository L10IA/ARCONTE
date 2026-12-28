# FORJA al rojo vivo: sugerencias proactivas e indicador visual

**Estado:** aprobada el 2 de diciembre de 2026 · aplica al cableado Desktop de FORJA (`E6-4` / `E6-6` / `E6-7`) y al motor proactivo (`E10-3` / `E10-7`).

## 1. Objetivo y regla UX «FORJA al rojo vivo»

Cuando el sistema detecte al menos una propuesta verificada pendiente de revisión —ya sea una nueva herramienta local o externa, la cristalización de un flujo repetitivo o una mejora al propio ARCONTE—, el logo de FORJA en la barra de navegación (`apps/desktop/src/renderer/main.tsx`, `./forja.svg`) debe iluminarse en **rojo intenso con halo carmesí muy notorio**, acompañado de una insignia numérica discreta con el conteo de propuestas pendientes.

Reglas de interacción y accesibilidad:
- **Accesibilidad sin depender solo del color:** incluir `aria-label` dinámico con el número exacto de propuestas pendientes (por ejemplo, `"FORJA · 2 propuestas pendientes"`), contraste suficiente sobre fondo claro y oscuro, y respeto estricto a `prefers-reduced-motion` (brillo estático notorio en lugar de pulso animado).
- **Cero invasividad (*pull*, nunca *push*):** quedan prohibidos los pop-ups modales, banners emergentes, *toasts* intrusivos o robos de foco. El usuario advierte la señal de reojo y abre FORJA cuando decida pausar su flujo actual.
- **Apagado inmediato del indicador:** el brillo rojo e insignia se apagan en cuanto las propuestas pendientes pasan a estado aceptado, pospuesto o descartado.

## 2. Cuatro niveles de inteligencia para perfiles científicos y de ingeniería

Para aportar valor real a científicos y programadores experimentados sin generar sugerencias genéricas, el motor de detección trabaja sobre evidencia estructurada de los proyectos habilitados en cuatro niveles:

1. **Cristalización de *glue code* en módulos deterministas:** detecta cuando los agentes escriben variantes repetidas del mismo parser, limpiador, conversor o validador entre sesiones y propone convertirlo en un módulo local determinista, versionado, probado y de 0 tokens (garantizando reproducibilidad científica y contratos fijos).
2. **Eliminación de fricción repetitiva:** identifica secuencias manuales recurrentes entre herramientas o formatos (por ejemplo, conversión/validación de datos tabulares, normalización de unidades, extracción estructurada de PDFs o generación repetitiva de artefactos) y propone envolver una biblioteca/CLI (`adopt-oss` / `adapt-wrapper`) o implementar una utilidad acotada (`build-new`).
3. **Cierre de vacíos de verificación y calidad:** a partir de errores recurrentes de QA, fallos de pruebas o divergencias entre artefactos, propone verificadores locales específicos (chequeo de invariantes numéricos, detección de *data leakage*, pruebas de *round-trip* sin pérdida o validación de contratos entre repositorios).
4. **Reutilización con memoria de dominio y linaje:** cruza proyectos, perfiles (`investigación`, `desarrollo`, etc.) y artefactos referenciados por SHA-256 para evitar duplicar capacidades ya existentes y restringir las sugerencias al stack, licencias y entorno reales del equipo.

## 3. Reglas anti-ruido (alta precisión, bajo volumen)

- **Umbral estricto de señal:** nunca encender el indicador por un evento aislado. Exigir recurrencia comprobada (por ejemplo, >= 3 ocurrencias en sesiones/proyectos habilitados), ahorro medible de tokens o pasos repetidos, o un fallo/bloqueo concreto que impida avanzar.
- **Observación estrictamente acotada:** solo analizar sesiones, demostraciones y proyectos autorizados explícitamente por el usuario (`§17`); prohibida la grabación permanente del escritorio o la lectura fuera del alcance autorizado.
- **Ficha técnica legible en <= 5 segundos:** al abrir FORJA desde el estado iluminado, cada propuesta presenta sin texto de relleno:
  1. **Evidencia exacta:** sesiones, archivos, artefactos o fallos donde se observó el patrón.
  2. **Propuesta técnica:** estrategia (`adopt-oss`, `adapt-wrapper`, `build-new` o propuesta de código), origen y licencia prevista.
  3. **Beneficio concreto:** determinismo, reproducibilidad, pasos o tokens ahorrados.
  4. **Permisos mínimos requeridos** declarados *antes* de fabricar o ejecutar nada.
- **Memoria persistente de rechazos:** cada tarjeta ofrece tres decisiones explícitas: **«Crear en FORJA»**, **«Posponer»** y **«No sugerir esto aquí»** (silencio persistente por patrón o por proyecto para evitar insistencias).

## 4. Fronteras de seguridad no negociables

- **Detectar es 100 % solo lectura:** el motor que evalúa patrones y enciende el logo rojo nunca descarga dependencias, escribe código productivo ni ejecuta scripts por iniciativa propia.
- **Doble compuerta humana ligada a huella SHA-256 (`E6-6`):** el usuario autoriza primero la preparación en FORJA y, antes de activar cualquier módulo o mejora, un verificador independiente (ajeno al agente autor) emite una atestación firmada (`ed25519`) sobre el paquete, diff, permisos efectivos y QA; cualquier cambio de bytes o permisos invalida la aprobación.
- **Aislamiento real (`E6-2`, `E6-3`):** el código adquirido o nuevo se prueba en clon desechable de VirtualBox con copias de entradas sintéticas/autorizadas, red cerrada por defecto y sin acceso a credenciales ni al perfil privado del anfitrión. Por contrato, ningún módulo puede elevar privilegios (`allowPrivilegeEscalation: false`), acceder al control de energía (`allowPowerControl: false`) ni inyectarse en el renderer privilegiado (`injectsIntoPrivilegedRenderer: false`).
- **Integridad de originales y reversión:** se verifica el SHA-256 de las entradas antes y después para asegurar que los archivos originales permanecen intactos, y toda capacidad activada conserva desactivación y *rollback* en un clic.

## 5. Puntos de integración objetivo

- **Interfaz de navegación (`apps/desktop`):** `apps/desktop/src/renderer/main.tsx` y `apps/desktop/src/renderer/style.css` (botón de navegación con `./forja.svg`, estado visual rojo notorio + insignia numérica + `aria-label`, respetando `prefers-reduced-motion`).
- **Núcleo FORJA ya integrado (`packages/core`):** `ForgeAcquisitionService` (`E6-4`), `ForgeIndependentVerifier` (`E6-6`) y `ForgeExtensionRegistry` (`E6-7`).
- **Paquetes de la Ola 5:** `E10-3` (detección de patrones y personalización sobre sesiones elegidas) y `E10-7` (conversión de necesidades detectadas en propuestas de FORJA).
