# ADR 0002 · SQLite y archivos JSON por servicio

**Estado** — En uso. La resolución de la diferencia con §20 sigue pendiente.

## Contexto

La especificación §20 pide SQLite con migraciones y transacciones. Tareas, ejecuciones y eventos comparten una base. El catálogo de organización tiene otra. [Migraciones](../../packages/storage/src/migrations/index.ts) · [Catálogo](../../packages/storage/src/organization-store.ts).

## Decisión

Conservar el esquema y las transacciones de esos almacenes. Otros servicios conservan su propio estado JSON versionado, como [memoria](../../packages/core/src/context-memory-service.ts), [permisos](../../packages/core/src/policy-broker-service.ts) y [flujos](../../packages/core/src/workflow-studio-service.ts). Esta división permite reabrir cada dominio con su lector existente.

## Consecuencias

La escritura de un documento o una transacción de una base protege ese almacén. Un fallo entre servicios requiere conciliación explícita. Las pruebas cubren [eventos repetidos](../../tests/integration/event-idempotency.test.ts) y [recuperación de tareas](../../tests/integration/task-recovery.test.ts). El dueño debe resolver si acepta la desviación o encarga migraciones con compatibilidad y recuperación.
