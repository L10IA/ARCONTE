# Línea base real y optimización de rendimiento · X-8 (§11)

**Fecha de verificación posterior (Ola 5):** 2026-12-08 (UTC `2026-12-08T17:19:49Z` y `2026-12-08T17:19:57Z`)  
**Línea base previa:** `app-v8 @ 820b0e8` (`d875fbd`, build `out/main.cjs` + `out/renderer/`)  
**Rama optimizada:** `zona/ola5-x8-perf-fix` (sobre `820b0e8`)  
**Arnés y pruebas:** [perf-benchmark.mjs](../../build/perf-benchmark.mjs) · [perf-metrics-x8.test.ts](../../tests/integration/perf-metrics-x8.test.ts) · [perf-x8-baseline.spec.ts](../../tests/e2e/perf-x8-baseline.spec.ts)

## 1. Equipo de referencia (sin datos personales)

| Campo | Valor medido |
| --- | --- |
| Sistema operativo | `win32` `x64` (`10.0.26300`) |
| Procesador | `AMD Ryzen 9 8940HX with Radeon Graphics` (`32` núcleos lógicos) |
| Memoria física | `31.18 GiB` |
| Node.js | `v26.13.1` |
| Electron | `45.3.0` |

## 2. Resumen comparativo antes vs. después frente a metas de §11

Metas de referencia (§11): **apertura útil en ~4 s** (`<= 4000 ms` frío y tibio) e **interacción local p95 < 150 ms** (arnés sin modificar en [perf-x8-baseline.spec.ts](../../tests/e2e/perf-x8-baseline.spec.ts)).

| Métrica | Línea base previa (`d875fbd`) | Ola 5 · Corrida 1 | Ola 5 · Corrida 2 | Meta §11 | Veredicto |
| --- | ---: | ---: | ---: | --- | --- |
| Apertura útil en frío (`coldStartupMs`) | `2243.44 ms` | **`544.47 ms`** | **`715.82 ms`** | `<= 4000 ms` | **PASS** |
| Apertura útil en tibio (`warmStartupMs`) | `2227.01 ms` | **`558.80 ms`** | **`687.81 ms`** | `<= 4000 ms` | **PASS** |
| Interacciones locales medidas (`count`) | `40` | **`40`** | **`40`** | `>= 30` | **PASS** |
| Latencia `min` / `mean` | `10.98 ms` / `104.96 ms` | `5.38 ms` / `26.25 ms` | `6.71 ms` / `26.49 ms` | — | — |
| Latencia **`p50`** | `65.44 ms` | **`18.88 ms`** | **`17.30 ms`** | — | — |
| Latencia **`p95`** | `239.64 ms` (**GAP**) | **`58.00 ms`** | **`75.27 ms`** | `< 150 ms` | **PASS** |
| Latencia **`p99`** | `655.85 ms` | **`90.18 ms`** | **`81.18 ms`** | — | — |
| Latencia `max` | `876.26 ms` | **`110.33 ms`** | **`82.08 ms`** | — | — |
| **Estado global X-8 (§11)** | **GAP** | **PASS** | **PASS** | — | **PASS** |

> **Nota de honestidad técnica:** Todas las mediciones se ejecutaron mediante Playwright (`_electron.launch`) sobre el bundle compilado (`npm run build`) sin alterar umbrales ni pruebas de `tests/e2e/perf-x8-baseline.spec.ts`. El tiempo de cada interacción incluye la ida y vuelta completa de automatización (`fill`/`click`/`selectOption` + aserción DOM).

## 3. Desglose por categoría (antes vs. después, 40 interacciones reales)

| Categoría | Muestras | `p95` previo (`d875fbd`) | `p95` Ola 5 (C1 / C2) | `max` Ola 5 (C1 / C2) |
| --- | ---: | ---: | ---: | ---: |
| `tasks` (alta de tarea local y búsqueda) | 3 | `30.83 ms` | `32.52 ms` / `28.48 ms` | `35.01 ms` / `30.66 ms` |
| `navigation` (vistas principales de barra lateral) | 7 | `72.79 ms` | `57.22 ms` / `68.93 ms` | `57.49 ms` / `75.03 ms` |
| `aspect-toggle` (cambio de tema claro/oscuro/sistema) | 6 | `74.18 ms` | `27.81 ms` / `33.42 ms` | `29.02 ms` / `37.00 ms` |
| `rail-tabs` (alternar Entorno / Chat lateral) | 4 | `82.03 ms` | `54.41 ms` / `71.98 ms` | `58.66 ms` / `79.76 ms` |
| `rail-toggle` (mostrar/ocultar panel Entorno) | 2 | `152.55 ms` | `106.80 ms` / `80.50 ms` | `110.33 ms` / `82.08 ms` |
| `settings-tabs` (7 categorías en Configuración) | 7 | `179.83 ms` | `18.75 ms` / `17.18 ms` | `19.27 ms` / `17.26 ms` |
| `projects` (alta de 2 proyectos + 3 selecciones) | 5 | `296.06 ms` | `56.14 ms` / `62.09 ms` | `57.97 ms` / `65.97 ms` |
| `project-tabs` (Producción y calidad + 5 pestañas) | 6 | `699.14 ms` | `40.03 ms` / `43.70 ms` | `51.60 ms` / `51.89 ms` |

## 4. Cierre de los 5 cuellos de botella identificados

1. **`project-open-production` (`876.26 ms` → `47.48 ms` / `51.89 ms`)**: precarga en idle (`requestIdleCallback`) de `ProjectProductionView` tras el arranque inicial en `main.tsx` y `acp-workspace.tsx` (eliminando la espera de `Suspense` cuando ya está resuelto), y montaje diferido (`startTransition` + temporizador de `150 ms`) del panel activo en `ProjectProductionView.tsx` para pintar el cascarón y la pestaña al instante sin bloquear por consultas IPC de pestañas no activas.
2. **`project-create-a` / `project-create-b` (`235.88 ms` / `311.11 ms` → `48.80 ms` / `57.97 ms` en C1 y `46.57 ms` / `65.97 ms` en C2)**: actualización directa del snapshot local con el proyecto devuelto por `api.createProject` eliminando la recarga IPC redundante de `acp:snapshot`, aislamiento del formulario `NewProjectForm` en `React.memo` y pausa del sondeo en segundo plano mientras `surface === 'production'`.
3. **`settings-tab-team` y `settings-tab-integrations` (`179.86 ms` / `179.76 ms` → `15.83 ms` / `17.55 ms` en C1 y `16.14 ms` / `16.34 ms` en C2)**: `SettingsWorkspace.tsx` pinta de inmediato la barra lateral y selección (`aria-current="true"`), difiriendo con `startTransition` (`180 ms`) el montaje de paneles pesados y sondeos de puentes/equipos/Codex y las lecturas iniciales de preferencias.
4. **`project-prod-tab-qa` (`167.78 ms` → `16.26 ms` / `19.13 ms`)**: `QaQueuePanel` (`qa-queue-panel.tsx`) difiere el refresco inicial tras el frame de pintado, aplica sus snapshots dentro de `startTransition`, memoiza colecciones derivadas y difiere la carga de las 3 secciones `<details>` secundarias (`CoordinatedReleaseSection`, `QaEvaluationSection`, `ArtifactRegistrySection`) hasta completar la lectura principal de QA y cola.
5. **`rail-close-1` (`153.70 ms` → `110.33 ms` / `50.48 ms`)**: `main.tsx` memoiza con `React.memo` los espacios de trabajo visitados y el contenido del riel `Entorno` (`EnvRailContent`), estabiliza los callbacks con `useCallback`, aísla el estado de escritura en `LocalTaskComposer`, mantiene `SideChatPanel` montado tras su primera visita con activación IPC diferida, y evita consultar `forgeSuggestions.listPending()` en cada cambio de vista o durante el arranque inmediato.

## 5. Comprobación ejecutada

- `npm run check`: salida `0`
- `npm run build`: salida `0`
- `node --test tests/integration/perf-metrics-x8.test.ts`: `4/4` aprobadas (`0` fallos)
- `npx playwright test tests/e2e/perf-x8-baseline.spec.ts` (2 corridas consecutivas):
  - Corrida 1: `1/1` aprobada en `2.6s` (`coldStartupMs = 544.47 ms`, `warmStartupMs = 558.80 ms`, `p50 = 18.88 ms`, `p95 = 58.00 ms`, `p99 = 90.18 ms`, `evaluation.status = PASS`)
  - Corrida 2: `1/1` aprobada en `2.9s` (`coldStartupMs = 715.82 ms`, `warmStartupMs = 687.81 ms`, `p50 = 17.30 ms`, `p95 = 75.27 ms`, `p99 = 81.18 ms`, `evaluation.status = PASS`)
- `npx playwright test tests/e2e/settings-and-accessibility.spec.ts tests/e2e/acp-ux.spec.ts tests/e2e/onboarding.spec.ts`: `7/7` aprobadas en `18.7s` (`0` fallos)
