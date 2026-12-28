# ADR 0004 · Conexión básica por defecto en los tres puentes MCP

**Estado** — Adoptada para los puentes 1.0.

## Contexto

Inicializar un servidor MCP por stdio también sirve para comprobar que el cliente lo encuentra. Esa comprobación puede hacerse localmente sin transferir datos del proyecto.

## Decisión

Exponer únicamente `bridge_ping` por defecto. Para delegar se exige `--allow-project-data` y `--project-root` con una raíz local existente. El acceso predeterminado es de lectura. Escribir requiere habilitar `--access read-write` y solicitar la operación en el modo admitido por el proveedor. [Política común](../../packages/mcp-bridges/src/bridge-policy.mjs) · [Configuración de los tres puentes](../../packages/mcp-bridges/README.md).

## Consecuencias

El recibo de ping acredita el transporte local. Una cuenta autenticada, el modelo y una delegación requieren evidencia propia. El directorio autorizado fija dónde inicia la CLI. La contención efectiva corresponde al proveedor y al sistema operativo. [Pruebas de los tres puntos de entrada](../../tests/integration/privacy-mcp.test.mjs).
