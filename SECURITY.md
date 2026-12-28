# Política de Seguridad de ARCONTE

## Versiones soportadas

| Versión | Estado |
| --- | --- |
| `1.0.x` | Con soporte de seguridad |
| `< 1.0.0` | Sin soporte |

## Reporte responsable de vulnerabilidades

**No abras una incidencia pública** para reportar vulnerabilidades de seguridad, fallos de aislamiento o fugas de credenciales.

- Usa **GitHub Private Vulnerability Reporting** (*Security → Advisories → Report a vulnerability*) en el repositorio oficial de ARCONTE.
- Incluye versión afectada, sistema operativo, pasos mínimos de reproducción y el impacto observado.
- Una vez verificada la corrección y publicada la versión parcheada, se documentará el aviso de seguridad correspondiente sin exponer datos de usuarios.

## Garantías de arquitectura y manejo de secretos

- **Cero secretos en repositorio e instalador:** ARCONTE nunca incluye claves API, cuentas preconfiguradas ni credenciales de usuario en el código fuente, las pruebas ni los artefactos distribuidos.
- **Frontera de escritorio endurecida:** El proceso *renderer* de Electron opera con `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, validación estricta de remitente en cada canal IPC y vistas previas HTML/SVG aisladas con CSP restrictivo (`script-src 'none'`).
- **Puentes MCP y procesos hijos acotados:** Los clientes y puentes operan por defecto en solo lectura y bajo políticas de ruta explícitas. Consulta [packages/mcp-bridges/SECURITY.md](packages/mcp-bridges/SECURITY.md) para el detalle del modelo de amenazas de los puentes.
- **Almacenamiento en reposo:** Los almacenes sensibles soportan cifrado local ligado al usuario del sistema operativo (`enc:v1` vía DPAPI) con escrituras atómicas y respaldo rotado.

## Firma y comprobación de la descarga

La versión 1.0 se distribuye sin firma digital. Descárgala solo desde las [versiones de este repositorio](https://github.com/L10IA/ARCONTE/releases) y compara la huella SHA-256 antes de ejecutarla. La [política de firma](docs/CODE_SIGNING_POLICY.md) explica cómo hacerlo y qué cambiará cuando haya certificado.

## Qué queda fuera de estas garantías

- Las órdenes que autorizas a un agente se ejecutan con tu usuario de Windows. ARCONTE no las encierra en un sistema aislado.
- Codex puede leer archivos del equipo fuera de la carpeta del proyecto. OpenCode y Antigravity abren además los servidores MCP que tengas configurados en ellos.
- Los clientes, los modelos y los servidores MCP de terceros tienen sus propias políticas. Consulta [la privacidad de ARCONTE](docs/PRIVACY.md).

## Avisos de terceros

Las dependencias y atribuciones de licencias se documentan en [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) y en el SBOM CycloneDX generado en cada compilación de liberación (`npm run release:sbom`).
