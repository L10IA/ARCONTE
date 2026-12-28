# Especificación · LIENZO (Estudio Creativo de ARCONTE 1.0)

**Estado:** Aprobada · 4 de diciembre de 2026

**Decisión arquitectónica asociada:** [ADR 0010](../adr/0010-lienzo-estudio-creativo-independiente.md)  
**Coordinación:** Antigravity (arquitectura e integración), Claude Code (dictamen de seguridad, licencias y fronteras sobre `43b1286`), Codex (arquitectura visual y UX minimalista para diseñadores).

---

## 1. Propósito e identidad

**LIENZO** es el estudio creativo independiente de ARCONTE para diseñadores, creadores, frontend y marketing. Vive **aparte de FORJA**, seleccionable **justo arriba de FORJA** en el panel lateral de navegación (`apps/desktop/src/renderer/main.tsx`), con identidad propia coherente con el Futurismo industrial de [DISENO.md](../../DISENO.md) (carbón, hueso, ocre y petróleo) y sale junto con **ARCONTE 1.0**.

- **FORJA** conserva intacto su rol de fábrica de capacidades, aislamiento, verificación independiente (`E6-6`) y evolución gobernada de ARCONTE. FORJA actúa como proveedor de capacidades pesadas para LIENZO (p. ej. FFmpeg LGPL, conectores externos y exportadores).
- **LIENZO** absorbe y evoluciona el **Estudio Visual** existente bajo una sola superficie minimalista con tres modos: **`Lienzo · Código/Preview · Video`**, más un cajón discreto de **`Conectores`**.

---

## 2. Alcance aprobado para la 1.0

1. **Lienzo infinito reticulado (Wireframe low-fi + Imágenes):**
   - Fondo reticulado fino de bajo contraste con *snapping* opcional, pan y zoom fluidos.
   - El usuario puede crear **múltiples marcos (*artboards*) de tamaño libre o por preset** (Desktop, Mobile, 16:9, 9:16, 1:1) dentro del mismo lienzo infinito.
   - Herramientas esenciales para diseñar un buen *low-fidelity wireframe* y componer imágenes: **Selección, Mano, Marco, Rectángulo, Elipse, Línea/Flecha, Texto e Imagen**, junto con un inspector derecho colapsable contextual y `Deshacer`/`Rehacer` transaccional.
   - Integración directa con generación de imagen (`generate_image`, Codex suscripción primero + APIs autorizadas del usuario) y galería versionada con SHA-256.
2. **Conversión profunda «Wireframe → Funcional con IA»:**
   - Soporte profundo para **HTML/CSS y React/Tailwind** desde el selector de destino.
   - Compilador determinista desde el grafo declarativo JSON + refinado opcional por agentes (Claude Code / Codex) y vista **lado a lado `Código/Preview`** revisable antes de aplicar al proyecto.
3. **Editor de Video multipista asistido por IA + Edición en vivo por agentes:**
   - Timeline multipista limpio (`video`, `audio`, `text` / subtítulos y `graphics`) sobre un contrato declarativo determinista compatible con proyectos estilo HyperFrames (sin copiar código propietario).
   - **Edición en vivo por agentes:** el documento de LIENZO opera mediante lotes de **operaciones atómicas** (`LienzoOperation`) con `actor` (`user | claude-code | codex | antigravity`), pila de `undo`/`redo` acotada y notificación en vivo al renderer (`arconte:lienzo:changed`). Cuando un agente añade pistas, ajusta clips, inserta subtítulos o crea marcos, el usuario lo ve reflejarse en vivo y puede revertirlo con `Ctrl+Z`.
   - **FFmpeg en build LGPL** adquirido y verificado bajo demanda por **FORJA** (`E6-5`) la primera vez que se renderiza video (mantiene ligero el instalador base y acredita a FORJA).
4. **Conectores externos múltiples bajo demanda (ADR-0008):**
   - Arquitectura extensible para **ElevenLabs** (voz, SFX, timestamps), **Higgsfield** (video generativo / image-to-video), **Figma**, **Canva** y futuros proveedores.
   - **Lo más seguro para el proyecto:**
     - Llaves de API del usuario en bóveda cifrada DPAPI (`safeStorage`) en proceso principal para ElevenLabs, Higgsfield y acceso acotado de solo lectura a Figma (Personal Access Token opcional).
     - Flujo **OAuth PKCE** en navegador del sistema con loopback de un solo uso listo para Figma y Canva cuando las apps oficiales estén registradas.
     - **Cero llaves incluidas, cero facturación silenciosa** (confirmación explícita de costo/créditos antes de cada operación remota, prohibidos los reintentos automáticos que consuman créditos) y escaneo obligatorio `findOutboundPrivateData`.

---

## 3. Fronteras de seguridad y licencias (dictamen de Claude Code)

- **Lienzo declarativo sin ejecución:** los wireframes se persisten como JSON y se dibujan en DOM/SVG puro; prohibido `innerHTML` y prohibido cargar SVGs externos sin sanear (`<script>`, `foreignObject`, `href` remotos).
- **Gate obligatorio `E4-4`:** toda vista previa ejecutable de HTML o Video corre en una vista aislada (`sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, sin preload privilegiado, partición aislada, red denegada por defecto y `will-attach-webview` bloqueado), respaldada por `untrusted-preview.test.ts`.
- **Frontera IPC `X-12`:** todos los canales `arconte:lienzo` validan `assertSender(event)` como primera sentencia, usan validadores puros en `apps/desktop/src/main/governance/lienzo-validation.ts` y quedan cubiertos por `security-x12-ipc-boundary.test.ts`.
- **Artefactos (`E4-9`) y anti-SSRF:** wireframes exportados, imágenes, fotogramas y renders se referencian por `sha256`. La importación de assets de conectores externos usa un perfil anti-SSRF propio (resolver una vez, bloquear rangos no públicos, fijar IP, sin redirecciones, lista blanca de hosts CDN por conector y límite de tamaño adecuado a multimedia).
- **Licencias (`E6-5` / `E11`):**
  - `OFL-1.1` habilitada explícitamente en `PERMISSIVE_LICENSES` de `packages/core/src/license-analyzer.ts` para fuentes locales.
  - FFmpeg exclusivamente en compilación **LGPL** (sin `--enable-gpl` ni `nonfree`), invocado como proceso externo por FORJA.
  - Esquema declarativo propio compatible con HyperFrames sin incorporar código propietario de terceros.

---

## 4. Hoja de ruta de construcción (Fases L0–L5)

| Fase | Alcance verificable | Gate obligatorio |
| :--- | :--- | :--- |
| **L0 · Base, identidad y contratos** | Spec + ADR 0010, `OFL-1.1` en `license-analyzer.ts`, contratos `lienzo.ts`, `LienzoService` con operaciones atómicas + `undo`/`redo` + suscripción en vivo, IPC fail-closed `arconte:lienzo`, entrada **LIENZO** arriba de FORJA y shell minimalista con Estudio de Imagen integrado. | `X-12` + `E6-5` |
| **L1 · Lienzo infinito reticulado completo** | Pan/zoom 60 fps, retícula fina con *snapping*, creación/redimensionado directo de marcos y nodos (incl. **Texto** e **Imagen**), atajos estándar (`V`, `H`, `F`, `R`, `O`, `L`, `T`, `I`, `Ctrl+Z`), inspector colapsable y exportación a `E4-9`. | L0 |
| **L2 · `E4-4` + Wireframe → Funcional** | Vista aislada `E4-4` (`untrusted-preview.test.ts`), compilador determinista a **HTML/CSS y React/Tailwind**, refinado opcional con Claude/Codex y comparativa lado a lado `Código/Preview`. | L1 + `E4-4` |
| **L3 · Editor de Video multipista con IA** | Timeline multipista (`video`, `audio`, `text`, `graphics`), scrubber frame a frame, herramientas MCP para edición en vivo de agentes (`lienzo_apply_ops`, `lienzo_snapshot_frame`) y render determinista vía FFmpeg LGPL en FORJA. | L2 + FORJA (`E6-5`) |
| **L4 · Conectores API (DPAPI)** | **ElevenLabs** (voz, SFX, timestamps palabra por palabra a pista `text`) y **Higgsfield** (image-to-video / B-roll sobre cola durable `work-queue`) con confirmación de gasto y `findOutboundPrivateData`. | L3 + ADR-0008 |
| **L5 · Conectores OAuth / Importación** | **Figma** (PAT acotado + OAuth PKCE) y **Canva** (OAuth PKCE) con importación segura de assets bajo perfil anti-SSRF por CDN. | L1 + perfil anti-SSRF |
