# ARCONTE security policy

[Español](SECURITY.md)

## Supported versions

| Version | Status |
| --- | --- |
| `1.0.x` | Receives security fixes |
| `< 1.0.0` | Not supported |

## Reporting a vulnerability

**Don’t open a public issue** for vulnerabilities, isolation failures or leaked credentials.

- Use **GitHub Private Vulnerability Reporting** (*Security → Advisories → Report a vulnerability*) in this repository.
- Include the affected version, your operating system, the shortest steps that reproduce the problem and what you observed.
- Once a fixed version is out, we’ll publish an advisory without exposing user data.

## Architecture and secrets

- **No secrets in the repository or installer.** ARCONTE never ships API keys, configured accounts or user credentials in its source code, tests or release files.
- **Locked-down desktop boundary.** Electron’s renderer runs with `contextIsolation: true`, `nodeIntegration: false` and `sandbox: true`. Every IPC channel checks its sender, and HTML and SVG previews are isolated under a strict CSP (`script-src 'none'`).
- **Limited MCP bridges and child processes.** Clients and bridges are read-only by default and follow explicit path policies. See the [bridge threat model](packages/mcp-bridges/SECURITY.en.md).
- **Storage at rest.** Sensitive stores support local encryption tied to the Windows user (`enc:v1` through DPAPI), with atomic writes and rotating backups.

## Signing and checking your download

Version 1.0 is distributed without a digital signature. Only download it from [this repository’s releases](https://github.com/L10IA/ARCONTE/releases) and compare the SHA-256 hash before running it. The [code signing policy](docs/CODE_SIGNING_POLICY.en.md) explains how, and what will change once there’s a certificate.

## Outside these guarantees

- Commands you allow an agent to run use your Windows account. ARCONTE doesn’t confine them to a sandbox.
- Codex can read files on your computer outside the project folder. OpenCode and Antigravity also start the MCP servers you’ve set up in them.
- Third-party clients, models and MCP servers have their own policies. See [ARCONTE privacy](docs/PRIVACY.en.md).

## Third-party notices

Dependencies and license attributions are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) and in the CycloneDX SBOM generated for each release (`npm run release:sbom`).
