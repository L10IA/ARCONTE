# ADR 0003 · Un escritor por worktree y un worktree por zona

**Estado** — Aceptada (24 de noviembre de 2026).

## Contexto

El plan identifica archivos compartidos de IPC y gobernanza a los que llegan varias entregas. Una edición concurrente en la misma copia dificultaría atribuir los cambios y revisar qué versión pasó las pruebas.

## Decisión

Cada zona modifica sus archivos en su propia rama y worktree. Una sola sesión escribe en cada copia. Z11 trabaja en la documentación y el README. La integración reúne los cambios y ejecuta la verificación completa.

## Consecuencias

Las zonas pueden avanzar en paralelo. Un cambio necesario fuera de zona se comunica al responsable. Esta regla organiza el desarrollo del repositorio. El aislamiento de ramas durante la ejecución de tareas por el producto sigue en E7-1.
