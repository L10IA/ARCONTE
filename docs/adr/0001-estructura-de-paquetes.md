# ADR 0001 · Seis paquetes y una aplicación de escritorio

**Estado** — Adoptada en la implementación, documentada el 24 de noviembre de 2026.

## Contexto

La especificación §5.2 propone dieciséis paquetes y permite ajustar la estructura si se registra el motivo. En el corte 9a9b32a, Desktop consume directamente los contratos y servicios del árbol.

## Decisión

Mantener juntos los servicios de dominio que comparten contratos y separar los límites que ya tienen consumidores o procesos propios. Los seis directorios son [contracts](../../packages/contracts), [core](../../packages/core), [storage](../../packages/storage), [agents](../../packages/agents), [mcp-bridges](../../packages/mcp-bridges) y [arconte-bar](../../packages/arconte-bar). La interfaz React y su puente IPC viven en [Desktop](../../apps/desktop/src).

## Consecuencias

Un cambio de memoria o FORJA puede seguirse desde su servicio en core hasta su consumidor en Desktop. La correspondencia con §5.2 debe mantenerse por responsabilidad. La división del módulo compartido de gobernanza corresponde a X-0.
