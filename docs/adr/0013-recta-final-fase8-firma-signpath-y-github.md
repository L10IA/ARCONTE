# ADR 0013 · Recta final 1.0: Fase 8, firma gratuita con SignPath Foundation y salida a GitHub

**Estado** — Aceptada (9 de diciembre de 2026), con consenso unánime `4/4` del Cónclave Técnico (`claude-opus-5-5`, `nvidia/nemotron-3-ultra-550b-a55b`, `nvidia/nemotron-3.5-super-vl-120b-a12b`, Antigravity) y adenda de OpenCode (`GPT-6.2 Sol`).

## Contexto

Para cerrar ARCONTE 1.0 (`0.1.17`, corte sobre `b022391` más integraciones `ola10-fix`, `revision-p3` y `puentes-instalacion`) era necesario resolver cuatro frentes pendientes de decisión humana y arquitectónica:

1. Los ajustes finales de seguridad de Electron (Fase 8: `B21` cifrado de cookies, `M12` CSP de LIENZO + `file://` frente a `arconte://`, y `B16` diálogos nativos de aprobación).
2. La estrategia de firma digital de binarios Windows (`X-1`) y su relación con el fuse `runAsNode` (`M15`), priorizando la opción gratuita más sencilla que permita distribuir con confianza en Windows SmartScreen desde México.
3. El ciclo de publicación del repositorio en GitHub (`X-11`): arranque en privado seguido de apertura pública segura.

## Decisión

### 1. Decisiones técnicas de Fase 8 (Cónclave unánime `4/4` + aprobación del proyecto)

1. **`B21` (`enableCookieEncryption`):** Mantener `enableCookieEncryption: false` en `build/electron-builder.yml` para la versión 1.0.
   - Verificado en el código fuente: `apps/desktop/src` no utiliza `cookies`, `document.cookie` ni particiones `persist:`. Los secretos reales en reposo se protegen mediante `electronSecretCipher` (`safeStorage`/DPAPI) y el sobre cifrado `enc:v1` ([ADR 0012](0012-cifrado-almacenes-en-reposo.md)).
   - Activarlo hoy introduce una migración irreversible ante degradaciones sin aportar reducción de riesgo medible. Se reabrirá únicamente si en versiones futuras ARCONTE almacena sesiones web con cookies persistentes.
2. **`M12a` (`ISOLATED_PREVIEW_CSP`):** Aceptar `style-src 'unsafe-inline'` en `packages/core/src/isolated-preview-policy.ts` para la 1.0.
   - El documento aislado corre bajo `default-src 'none'`, `script-src 'none'`, `connect-src 'none'`, `frame-ancestors 'none'` y partición efímera sin red ni `preload`. Sin JavaScript ni acceso a red, el CSS inline saneado no ejecuta código ni exfiltra datos.
3. **`M12b` (`file://` frente a protocolo propio `arconte://`):** Mantener `file://` y `grantFileProtocolExtraPrivileges: true` en la versión 1.0, difiriendo la migración a `arconte://` (junto con la migración de `localStorage` por cambio de origen) a la 1.1.
   - **Comprobación empírica en Electron 45.3.0 (10 de diciembre de 2026):** La prueba [lienzo-preview-styles.spec.ts](../../tests/e2e/lienzo-preview-styles.spec.ts) confirmó el hallazgo del Cónclave y OpenCode: ambos `<iframe sandbox="" srcDoc>` embebidos de LIENZO heredaban `style-src 'self'` de `apps/desktop/src/renderer/index.html`, dejando los paneles sin estilos (`rgba(0, 0, 0, 0)` y `0px`).
   - **Resolución aplicada:** Se conservaron intactas las restricciones de `index.html`, se sustituyeron los dos `srcDoc` embebidos por vistas previas declarativas en React estilizadas mediante `lienzo-workspace.css` (`lienzo-embedded-preview` y `lienzo-video-preview-stage`), y se mantuvo la vista previa HTML+CSS completa en la ventana aislada E4-4 (`apps/desktop/src/main/isolated-preview.ts`, partición `arconte-untrusted-preview`), verificando estilos aplicados y `0` violaciones `style-src` en ambas superficies en Electron real.
4. **`B16` (diálogos nativos de aprobación):** Mantener los diálogos nativos del proceso principal acotados a la lista cerrada de operaciones irreversibles o de alto impacto para 1.0, sin rediseño global de permisos.

### 2. Firma de código gratuita para lanzamiento (`X-1` + `M15`) — SignPath Foundation

1. **Proveedor elegido:** **SignPath Foundation** (`https://signpath.org/open-source`) como vía gratuita ($0), válida sin restricción geográfica desde México, con HSM gestionado y reputación pública en Windows SmartScreen para proyectos de código abierto bajo licencia `MIT` ([ADR 0007](0007-licencia-publica.md)).
   - En el programa gratuito de la fundación, el certificado público emitido muestra como editor verificado a **SignPath Foundation** avalando compilaciones reproducibles generadas exclusivamente por CI pública; si en el futuro se requiere mostrar la entidad comercial propia directamente, el mismo punto de activación en `.github/workflows/ci.yml` admite cambiar a una CA comercial con Cloud HSM.
2. **Política pública obligatoria:** Se incorpora [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md) con el aviso exigido, alcance de artefactos firmados (`ARCONTE-Setup-x64.exe`, `ARCONTE.exe`, `ArconteBar.exe`, `ArconteProgress.dll`), trazabilidad de roles y restricción estricta a GitHub Actions (`sign-and-publish` bajo `environment: release`).
3. **Prerrequisito técnico (`M15`):** Antes de habilitar la firma pública en CI se deberá introducir un lanzador dedicado para los puentes MCP y pasar `runAsNode: false` en `build/electron-builder.yml` para evitar abuso de un binario firmado mediante `ELECTRON_RUN_AS_NODE=1`.

### 3. Salida a GitHub (`X-11`): Privado primero → Público saneado

1. **Fase 1 (Privado):** El repositorio arranca en GitHub como **privado**, con protección de rama principal, *Secret Scanning + Push Protection*, *Dependabot* y aprobaciones obligatorias en el entorno `release` de GitHub Actions.
2. **Fase 2 (Compuerta previa a abrir en público y activar SignPath):**
   - Retirar o depurar los archivos con identificadores privados de laboratorio, sesiones y máquinas inventariados en [publicacion-repositorio-inventario.md](../plans/publicacion-repositorio-inventario.md).
   - Exportar un historial limpio libre de correos personales históricos y de las 13 excepciones heredadas de commits iniciales.
   - Confirmar `0` hallazgos en `npm run security:check` (`osv`, `gitleaks`, `verifyDistPrivacy`), `0` en `security-scan.mjs history`, presencia de [LICENSE](../../LICENSE), [THIRD-PARTY-NOTICES.md](../../THIRD-PARTY-NOTICES.md), [SECURITY.md](../../SECURITY.md) y [CODE_SIGNING_POLICY.md](../CODE_SIGNING_POLICY.md).

## Consecuencias

- Quedan cerradas sin ambigüedad las decisiones técnicas de Fase 8, la ruta gratuita de firma para 1.0 y la secuencia de publicación en GitHub.
- La integración en CI de `signpath/github-action-submit-signing-request` se activará en el job `sign-and-publish` de `.github/workflows/ci.yml` una vez publicado el repositorio saneado, aprobado el proyecto en SignPath Foundation y cerrado `runAsNode: false`.
