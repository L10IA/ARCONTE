# ARCONTE in English: voice, rules and glossary

ARCONTE is a Windows desktop app where people coordinate AI agents on their own projects. The source language is Spanish (Mexico). This guide governs the English edition. The goal is an adaptation: an English speaker should feel the product was written for them, and lose none of the meaning, conditions or warnings in the original.

## Voice

- US English. Plain, calm and specific, like a competent colleague. Contractions are fine ("can't", "you'll").
- Rewrite the sentence the way a native product writer would. Do not follow Spanish word order, do not stack nouns, and avoid "in order to", "it is possible to", "proceed to", "realize", "correctly".
- Address the user as "you". Labels and buttons start with a verb: "Save template", "Check again".
- Sentence case everywhere: "Context memory", not "Context Memory". Exception: "Direct Chat", "Teams" (the feature) and product names.
- Errors say what happened and what to do next. "No se pudo abrir el archivo." → "Couldn't open the file." Never "Failed to…" followed by blame. Keep every instruction that the original gives.
- Never weaken or strengthen a guarantee. "puede consumir cuota" → "may use your quota". "solo lectura" → "read-only". If the Spanish limits a promise, the English limits it too.
- Security and consent texts are precise: who receives what, what is allowed, for how long.
- No exclamation marks, no marketing language, no emoji unless the original has them.
- "Select" for options and lists, "click" for buttons and links, "press" for keys, "enter" or "type" for text fields.

## Mechanics

- Spanish quotes «…» become curly double quotes “…”. Keep straight quotes, backticks and code exactly as they are.
- Placeholders `{0}`, `{1}`, `{{projectName}}` must all appear. Reorder them freely. Do not add or drop any.
- Keep leading and trailing spaces, line breaks, Markdown markers, HTML tags, `[error:codes]`, file names, paths, field names (`dataRoot`, `maxSteps`), commands, keys and URLs.
- Some sentences are split around a value in the code and reach you as consecutive fragments ("Quedan ", " tareas."). Translate them so that they read well when joined in that order.
- `&` inside a menu label marks the keyboard mnemonic. Keep exactly one `&`, before a letter of the English label.
- Plural alternatives arrive as separate words ("tarea" / "tareas"). Translate each one ("task" / "tasks").
- Keep the middle dot ` · ` as a separator. "nº" → "no." Use "e.g." sparingly; prefer "for example".
- Length matters for buttons, tabs and badges: stay close to the Spanish length.

## Names that never change

ARCONTE, LIENZO, FORJA, EGM, Codex, Claude Code, Antigravity, Gemini, OpenCode, OpenRouter, OmniRoute, NVIDIA NIM, DeepSeek, Kimi, Figma, Canva, Higgsfield, ElevenLabs, Blender, Windows, GitHub, Git, MCP, ACP, API, CLI, skills, plugins, SHA-256, README.md.

LIENZO and FORJA are products and keep their Spanish names in capitals. The common noun "lienzo" (a drawing surface inside LIENZO) is "canvas".

## Glossary

| Spanish | English | Notes |
| --- | --- | --- |
| encargo | assignment | What you hand to an agent. "Encargar" → "assign". |
| tarea | task | |
| tarea individual | single task | Chat mode. |
| repartir / reparto | split up the work / assignments | "reparto automático" → "automatic split" |
| Repartir en automático | Split automatically | |
| delegar | delegate | |
| frente | workstream | |
| puesto | role | Team template. `seatId` stays. |
| titular | primary | The primary agent of a role. |
| respaldo (agent) | backup | "Añadir respaldo" → "Add backup" |
| respaldo (data) | backup | "Datos y respaldos" → "Data and backups" |
| relevo | handoff | When a backup takes over, or between tools. |
| equipo (agents) | team | The feature is "Teams". |
| equipo (computer) | computer, or PC | "en tu equipo" → "on your computer" |
| orquestador / coordinador | orchestrator / coordinator | |
| obrero | worker | |
| verificador | verifier | |
| dictamen | verdict | |
| segunda opinión | second opinion | |
| consulta | request | A call to a model. In local search, "query". |
| turno | turn | |
| hilo | thread | |
| cuota | quota | |
| tope | cap, limit | "Tope de tokens" → "Token cap" |
| llave / clave de API | API key | |
| carpeta | folder | |
| huella | hash | When it is SHA-256. Otherwise "fingerprint". |
| deriva | drift | |
| procedencia | provenance | Simple UI: "source". |
| instantánea | snapshot | |
| entrega | delivery | "Revisar entregas" → "Review deliverables" |
| entregable | deliverable | |
| recibo / acuse | receipt / confirmation | |
| permiso | permission | |
| autorizar | authorize | "aprobar" → "approve", "conceder" → "grant", "revocar" → "revoke" |
| alcance | scope | |
| borrador | draft | |
| ficha | record | Organization: "project record". |
| ficha de adaptación | adaptation brief | FORJA. |
| capacidad | capability | |
| bandeja | inbox | "bandeja del sistema" → "system tray" |
| barra superior | top bar | |
| Barra ARCONTE | ARCONTE Bar | |
| apagado con drenaje | shutdown with draining | "drenaje" → "draining": finishes active work first. |
| perfil | profile | |
| puente (MCP, local) | bridge | |
| cliente | client | The program that connects to a model. |
| cuaderno de experimentos | experiment notebook | |
| maqueta | mockup | |
| prototipo | prototype | |
| marco | frame | |
| marca, kit de marca | brand, brand kit | |
| ajustes, configuración | settings | |
| pendiente (noun) | to-do | As status: "Pending". |
| deshacer / rehacer | undo / redo | |
| adjunto | attachment | |
| ruta | path | |
| comprobar | check | "verificar" → "verify" |
| elegir | choose | |
| guardar | save | |
| quitar / eliminar | remove / delete | Do not swap them. |
| descartar | discard | |
| omitir | skip | |
| reintentar | try again, retry | |

## Section names (use exactly these, also inside help texts)

| Spanish | English |
| --- | --- |
| Inicio | Home |
| Chat, Chat directo | Chat, Direct Chat |
| Historial | History |
| Favoritos | Favorites |
| Proyectos | Projects |
| Nuevo proyecto | New project |
| Tareas / Tareas del proyecto | Tasks / Project tasks |
| Organización | Organization |
| Memoria de contexto | Context memory |
| Memoria y ahorro | Memory and savings |
| Actualización periódica | Periodic refresh |
| Actividad de los agentes | Agent activity |
| Chat lateral | Side chat |
| Entorno | Environment |
| Producción y calidad | Production and quality |
| Colaboración y decisiones | Collaboration and decisions |
| Ejecución coordinada en equipo | Coordinated team run |
| Entregables | Deliverables |
| Editor de proyecto | Project editor |
| Encuadre | Focus view |
| Estudio visual | Design studio |
| Cola global | Global queue |
| Configuración | Settings |
| Apariencia y accesibilidad | Appearance and accessibility |
| Modelos y suscripciones | Models and subscriptions |
| Privacidad y seguridad | Privacy and security |
| Datos y respaldos | Data and backups |
| Barra ARCONTE y atajos | ARCONTE Bar and shortcuts |
| Integraciones | Integrations |
| Conexiones por API | API connections |
| Puente local | Local bridge |
| Skills y plugins | Skills and plugins |
| Equipo (settings) | Team |
| Equipo base | Base team |
| Organigrama | Team chart |
| Niveles | Levels |
| Ayuda | Help |
| Apagado automático con drenaje | Automatic shutdown with draining |
| Aspecto | Appearance |
| Sin proyecto | No project |
| Nuevo chat | New chat |
| Elegir carpeta | Choose folder |
| Guardar tarea | Save task |
| Preparar plan de equipo | Prepare team plan |
| Permitir esta vez | Allow this time |
| Permitir de forma persistente | Always allow |
| Rechazar esta vez | Reject this time |
| Rechazar de forma persistente | Always reject |
| Espera tu permiso | Waiting for your permission |
