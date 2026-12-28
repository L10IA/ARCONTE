# ADR 0005 · Dos transportes para las consultas de agy

**Estado** — Adoptada en el ejecutor de Desktop. Validación real del texto largo pendiente al corte.

## Contexto

Antigravity 1.5.16 acepta el texto corto como valor de `--print`. En Windows la línea de órdenes tiene un límite de 32 767 caracteres y escapar comillas y barras puede ampliar el argumento.

## Decisión

[runCliAgent](../../packages/agents/src/cli-agent-runner.ts) estima la longitud con el escape. Hasta 24 000 unidades inclusive pasa un único argumento `--print=<texto>` y pide salida JSON. Por encima usa `--input-format stream-json --output-format stream-json --print=` y escribe por stdin una línea JSON con `event: "user"`, `message.role: "user"` y el texto en `message.content`. El lector exige un evento final `result` válido.

## Consecuencias

El margen evita truncar encargos y adjuntos largos. Los cortos viajan en la línea de órdenes local. El [puente MCP](../../packages/mcp-bridges/src/antigravity-mcp-server.mjs) conserva la vía corta y rechaza el exceso. [Las pruebas con proceso inyectado](../../tests/integration/cli-agent-project.test.ts) cubren el umbral y el análisis de eventos. [La prueba optativa con agy real](../../tests/integration/agy-live.test.ts) exige que el modelo devuelva el marcador en cada vía. Falta el recibo de ambas en la versión vigente.
