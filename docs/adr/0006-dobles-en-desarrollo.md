# ADR 0006 · Ejecutores de prueba restringidos al desarrollo

**Estado** — Adoptada en el build empaquetado.

## Contexto

EGM y Ejecutar en equipo necesitan pruebas repetibles de roles, interrupciones y revisión sin cuentas ni consumo. Presentar sus respuestas de prueba como trabajo de proveedores invalidaría la aceptación.

## Decisión

En el [proceso principal](../../apps/desktop/src/main/governance.ts), las variables `ARCONTE_EGM_TEST_EXECUTOR` y `ARCONTE_TEAM_TEST_EXECUTOR` solo seleccionan el doble cuando `app.isPackaged` es falso. La misma frontera protege el [códec de prueba de FORJA](../../apps/desktop/src/main/forge.ts) y las [trazas ACP](../../apps/desktop/src/main/acp-workspace.ts).

## Consecuencias

Las pruebas de [EGM en Electron](../../tests/e2e/egm-workflow.spec.ts) y [equipo en Electron](../../tests/e2e/v1-features.spec.ts) acreditan la interfaz de desarrollo. Los recorridos con proveedores instalados siguen pendientes. Esta guarda es específica de los conmutadores de desarrollo. El apagado simulado y la comparación determinista siguen presentes en el producto y constan como parciales en la [trazabilidad](../plans/requirements-traceability.md).
