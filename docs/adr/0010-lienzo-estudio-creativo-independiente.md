# ADR 0010 · LIENZO como estudio creativo independiente arriba de FORJA

- **Fecha:** 4 de diciembre de 2026
- **Estado:** Aceptado
- **Relacionado:** [Especificación de LIENZO](../specs/lienzo-estudio-creativo.md), [ADR 0008](0008-obreros-por-api-del-usuario.md), [ADR 0009](0009-forja-al-rojo-vivo-y-compuerta-seguridad.md)

## Contexto

ARCONTE 1.0 incorpora edición visual, generación de imágenes, conversión de wireframes low-fidelity a código funcional (HTML/CSS y React/Tailwind), edición de video multipista asistida por IA y conectores creativos externos (ElevenLabs, Higgsfield, Figma, Canva).

Alojar esas herramientas dentro de **FORJA** mezclaba dos dominios incompatibles en experiencia de usuario: la fábrica gobernada de capacidades/aislamiento/verificación del sistema frente a un taller minimalista pensado para diseñadores y creadores.

## Decisión

1. **Separar la suite creativa en un módulo hermano llamado `LIENZO`**, seleccionable en el panel lateral de ARCONTE Desktop **inmediatamente arriba de `FORJA`**, con marca minimalista propia alineada al Futurismo industrial.
2. **Mantener `FORJA` como proveedor de capacidades pesadas** para LIENZO (FFmpeg LGPL bajo demanda, módulos de render, conectores externos verificados y exportadores).
3. **Unificar los modos de LIENZO sobre un documento JSON declarativo y un log de operaciones atómicas:**
   - Permite un lienzo infinito reticulado en DOM/SVG seguro (sin ejecución de scripts ni `innerHTML`).
   - Habilita **edición en vivo por agentes** (Claude Code, Codex, Antigravity) con suscripción IPC en tiempo real y `Deshacer`/`Rehacer` atómico para el usuario.
   - Alimenta de forma determinista la conversión profunda a **HTML/CSS y React/Tailwind** y el timeline multipista de video.
4. **Exigir gates de seguridad antes de cada superficie ejecutable o externa:**
   - Vista aislada `E4-4` obligatoria antes de ejecutar previews de HTML o Video.
   - `OFL-1.1` reconocida como licencia permisiva en `license-analyzer.ts` (`E6-5`).
   - Conectores externos regidos por ADR-0008 (DPAPI en proceso principal para API keys, PKCE loopback para OAuth, cero facturación silenciosa, `findOutboundPrivateData` y anti-SSRF con allowlist de CDN).

## Consecuencias

- **Positivas:** FORJA permanece enfocada en seguridad y capacidades; LIENZO ofrece una UX limpia y dedicada para diseñadores; la edición en vivo por agentes y el `undo`/`redo` comparten el mismo motor de operaciones desde la Fase L0.
- **Compromisos:** la entrega se ordena estrictamente por fases (`L0` → `L5`) para que ningún modo ejecutable o remoto se abra antes de cerrar su gate (`X-12`, `E4-4`, `E6-5`, anti-SSRF).
