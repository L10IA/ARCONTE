# ADR 0009 · FORJA al rojo vivo, aislamiento de capacidades y compuerta de seguridad CI

**Estado** — Aprobada (2–3 de diciembre de 2026).

## Contexto

Durante el cierre hacia ARCONTE 1.0 se aprobaron e integraron dos decisiones operativas críticas para la experiencia de FORJA y la seguridad del repositorio y de los canales IPC de Electron Desktop:

1. El motor proactivo de sugerencias de FORJA (`E10-3` / `E10-7`, `docs/specs/forja-sugerencias-y-alerta-roja.md`) necesitaba una señal visual inconfundible pero estrictamente no invasiva (*pull*, nunca *push*) sobre proyectos explícitamente autorizados.
2. El análisis continuo en CI (`X-4`, `osv`, `gitleaks`, `verifyDistPrivacy`, `runSupplyChainAudit`) debía cerrar vulnerabilidades conocidas de herramientas de empaquetado sin relajar la detección de secretos reales en el árbol actual ni en la distribución empaquetada (`dist/win-unpacked`).

## Decisión

1. **Indicador «FORJA al rojo vivo» (*pull-only*, acceso *opt-in*):**
   - `nav-forge` muestra estado `is-hot`, halo carmesí, insignia numérica y `aria-label` dinámico singular/plural únicamente cuando existen propuestas pendientes verificadas; respeta `prefers-reduced-motion: reduce` y `:root[data-motion="reduced"]` sin animaciones continuas, prohíbe modales/pop-ups/*toasts* y apaga la alerta en cuanto `pendingCount === 0`.
   - `ForgeSuggestionsService` y su collector de Desktop son 100 % de solo lectura sobre proyectos explícitamente autorizados por el usuario y ofrecen las decisiones «Crear en FORJA», «Posponer» y «No sugerir esto aquí».
2. **Frontera IPC *fail-closed* por dominio:**
   - Todos los módulos de canales IPC en `apps/desktop/src/main/governance/*.ts` y los registros `ipcMain.handle` en `apps/desktop/src/main/*.ts` validan el remitente al entrar (`assertSender(event)`, `assertLocalSender(event)`, `options.assertSender(event)` o `assertMainSender(event)` antes de invocar servicios), todas las `BrowserWindow` en `apps/desktop/src/main/**` exigen `contextIsolation: true`, `nodeIntegration: false` y `sandbox: true`, y ningún archivo de `desktop-api` o `preload` expone canales de ejecución genérica de shell.
   - Los despachadores endurecidos (`authorized-savings-handler.ts`, `research-experiment-handler.ts`, `forge-acquisition-handler.ts`, `diagnostics-portable-handler.ts`, `support-bundle-handler.ts`, `power-handler.ts`, `visual-studio-validation.ts`, `project-editor-handler.ts` y `forge-suggestions-handler.ts`) aplican, según el contrato de cada dominio, rechazo recursivo de claves prohibidas (`__proto__`, `constructor`, `prototype` y claves de ruta como `projectRoot`/`rootDir`/`filePath`/`statePath`/`baseDir`), validación de prototipo plano donde corresponde y enmascarado de rutas internas del anfitrión en respuestas/errores.
3. **Compuerta de seguridad en CI y empaquetado (`build/security-exceptions.json`):**
   - Se fijan `overrides` en `package.json` (`cross-spawn@7.1.0`, `minimatch@11.0.10`, `tar@8.1.0`) aprobados el 3 de diciembre de 2026.
   - El árbol de trabajo actual debe permanecer con **0** fugas en `gitleaks` y **0** hallazgos en `verifyDistPrivacy`; los **13** rastros sintéticos históricos de pruebas anteriores quedan documentados con responsable, motivo y caducidad explícita (`2027-06-01`) en `build/security-exceptions.json`.

## Consecuencias

- Ninguna capacidad nueva ni sugerencia proactiva eleva privilegios (`allowPrivilegeEscalation: false`, `allowPowerControl: false`, `injectsIntoPrivilegedRenderer: false`) ni accede al sistema de archivos sin pasar por la doble compuerta usuario + verificador independiente.
- Cada cambio en dependencias, mensajes compilados en `out/main.cjs` o manejo de IPC se valida automáticamente contra `npm run security:check` (`osv`, `gitleaks`, `verifyDistPrivacy`) y la batería consolidada `security-x12-ipc-boundary.test.ts` antes de etiquetar una candidata de lanzamiento.
