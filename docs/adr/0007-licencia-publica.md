# ADR 0007 · Licencia para la distribución pública

**Estado** — Aceptada (`MIT` para ARCONTE + elección `MPL-2.0` para `libical 3.0.20`).

## Contexto

El árbol incluye el [texto MIT](../../LICENSE), [avisos de terceros](../../THIRD-PARTY-NOTICES.md) y [avisos de EGM](../../packages/core/licenses/egm-NOTICE.txt). La especificación §14.4 requiere definir la licencia pública de ARCONTE y resolver explícitamente la elección de licencia de las dependencias duales antes de distribuir.

En particular, `ArconteBar` enlaza estáticamente `libical 3.0.20`, publicada bajo licencia dual `MPL-2.0 OR LGPL-2.1`.

## Decisión

1. **ARCONTE se distribuye bajo licencia `MIT`** ([LICENSE](../../LICENSE)).
2. **Para `libical 3.0.20` enlazado estáticamente se elige explícitamente `MPL-2.0`** (descartando `LGPL-2.1`), manteniendo en [THIRD-PARTY-NOTICES.md](../../THIRD-PARTY-NOTICES.md) el enlace al código fuente oficial (`https://github.com/libical/libical/releases/tag/v3.0.20`).
3. **Los módulos externos y especificaciones empaquetadas** conservan sus atribuciones y avisos originales (`egm` Apache-2.0, `crc32.js` Apache-2.0, `ZXing-C++` Apache-2.0, `libzueci` BSD-3-Clause, `nlohmann/json` MIT) y se registran en el SBOM CycloneDX generado por `build/release.mjs`.

## Consecuencias

- Se cierra X-11 para el empaquetado y distribución pública de ARCONTE 0.1.17.
- La compatibilidad `MIT` + `MPL-2.0` (a nivel de archivo fuente, con enlace al código de `libical`) queda documentada en `THIRD-PARTY-NOTICES.md` y en el SBOM.
- La decisión sobre la limpieza del historial público sigue tratándose aparte en el [inventario de publicación](../plans/publicacion-repositorio-inventario.md).
