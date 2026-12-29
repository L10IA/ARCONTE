# Code signing policy

[Español](CODE_SIGNING_POLICY.md) · 29 December 2026

**ARCONTE 1.0 isn’t digitally signed for Windows.** The project will apply to SignPath Foundation’s free program, which requires a published release first. Until there’s a certificate, Windows will show a warning when you open the installer, and the SHA-256 hash lets you check that the file is the one we published.

If the application is approved, later versions will carry this credit:

> Free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## Check a download

1. Only download `ARCONTE-Setup-x64.exe` from [this repository’s releases](https://github.com/L10IA/ARCONTE/releases).
2. Open PowerShell in your downloads folder and run:

   ```powershell
   Get-FileHash -Algorithm SHA256 .\ARCONTE-Setup-x64.exe
   ```

3. Compare the result with the hash on that release’s page. If even one character is different, delete the file and [let us know](../SECURITY.en.md).

The hash shows that your copy is identical to the published one. It doesn’t replace a signature, which also identifies the publisher.

## Updates from the app

From 1.0.1, ARCONTE downloads a version notice signed with the project’s own Ed25519 key. The public keys ship inside the app. ARCONTE checks the signature, the expiry date, the size and the installer’s SHA-256 hash when it downloads it, and again right before opening it. If anything doesn’t match, it doesn’t open it.

This signature is not the Windows one: it protects the update, but Windows doesn’t recognize it and may show its warning or block the installer. The private key is encrypted and kept outside the repository and GitHub. A spare key exists in case the main one is lost ([ADR 0016](adr/0016-actualizacion-desde-la-aplicacion.md), in Spanish).

## What will be signed

Only files created by this project and built by GitHub Actions from the code in this repository:

- `ARCONTE-Setup-x64.exe`, the installer.
- `ARCONTE.exe`, the app.
- `ArconteBar.exe`, the optional bar.
- `ArconteMcp.exe`, the MCP relay ([ADR 0014](adr/0014-relevo-mcp-nativo-y-run-as-node.md), in Spanish).
- `ArconteProgress.dll`, the installer’s progress window.

Local builds, unprotected branches and unreviewed outside changes will never be signed.

## Roles and control

| Role | Responsible |
| --- | --- |
| Committers and reviewers | [L10IA](https://github.com/L10IA) |
| Approvers | [L10IA](https://github.com/L10IA) |

- Anyone with write access to the repository or to signing uses multi-factor authentication.
- Changes from other people are reviewed before they’re merged.
- Every signature needs manual approval, with all [CI](../.github/workflows/ci.yml) checks passing on the protected main branch.
- The signing key stays on the service’s secure hardware. Nobody downloads it.

## Privacy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. See the [privacy policy](PRIVACY.en.md) for what each provider receives.

## Uninstalling

The installer registers ARCONTE under **Settings → Apps → Installed apps** in Windows, where you can uninstall it. Your data stays until you delete it.
