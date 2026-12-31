<p align="center"><img src="docs/assets/arconte.svg" alt="" width="84"></p>
<h1 align="center">ARCONTE</h1>
<p align="center">Your AI agents, together on the same project. A free, open source app for Windows.</p>
<p align="center"><a href="README.md">Español</a> · <strong>English</strong></p>
<p align="center">
  <a href="https://github.com/L10IA/ARCONTE/releases/latest">Download</a> ·
  <a href="https://getarconte.com/en/">Website and video</a> ·
  <a href="docs/manual/en/README.md">Manual</a> ·
  <a href="https://getarconte.com/en/blog/">Guides</a>
</p>

![ARCONTE team chat with Claude Code, Codex and OpenCode working on a website at the same time](docs/assets/equipo-en.webp)

If you already use Claude Code or Codex, ARCONTE lets them work in the same folder at the same time without overwriting each other’s files. You write one request, each agent does its part in its own copy and ARCONTE merges the changes into your project. You decide what stays.

## What you can do

- **Work as a team.** Bring up to eight Claude Code, Codex, Antigravity and OpenCode agents into one chat. You can use the same client more than once with different models.
- **Merge and undo.** ARCONTE can run your tests before merging each part. **Undo** removes one agent’s work and keeps the rest.
- **Design in LIENZO.** Agents draw in the same document you’re editing. Your undo button only affects your own changes.
- **Add tools in FORJA.** Review skills, plugins and MCP servers before you install them, then choose which projects can use them.
- **Get a second opinion.** Split a review among several agents and have one that wasn’t involved check their reports.

![Designing a home page in LIENZO with two agents](docs/assets/lienzo-en.webp)

The amber square in the logo tells you how things are going. It pulses while agents are working. When they need a decision from you, it holds still with an outline.

## Install

You need 64-bit Windows 11 and at least one client signed in to your own account, such as Claude Code or Codex, or an API connection. We haven’t tested it on Windows 10.

1. Download `ARCONTE-Setup-x64.exe` from the [latest release](https://github.com/L10IA/ARCONTE/releases/latest).
2. Open PowerShell in your downloads folder and compare the hash with the one listed in that release.

   ```powershell
   Get-FileHash -Algorithm SHA256 .\ARCONTE-Setup-x64.exe
   ```

3. Run the installer. It installs for your user account and doesn’t ask for administrator rights.

> [!IMPORTANT]
> **Windows will show a warning.** ARCONTE 1.0 isn’t digitally signed yet, so SmartScreen will say “Windows protected your PC”. If the hash matches, click **More info**, then **Run anyway**. If it doesn’t, delete the file. You don’t need to turn off any protection. If **Smart App Control** is on, Windows may block the installer without offering that option. In that case, wait for the signed version. Read [our code signing policy](docs/CODE_SIGNING_POLICY.en.md).

## Your first task

1. In **Getting started**, connect an agent and choose a folder.
2. If you want to split up the work, click **Add agent**. The first one on the list splits it up.
3. Write your request, such as “Fix the contact form and write tests for it”, and click **Start**.
4. Answer any permission requests, then review the result under **Changes**.

Start with a project saved in Git or a copy of one. The full guide is in [Work with several agents](docs/manual/en/04-assignments-permissions-and-tasks.md#work-with-several-agents-in-one-chat).

## Before you start

- ARCONTE is free. Each agent uses the allowance or credit in your own account with its provider.
- Commands you allow run as your Windows user and can reach other folders. Codex can read files outside the project.
- A merge is only as safe as your tests. If the project has none, review the changes.
- From 1.0.1, ARCONTE can check for new versions and update in one click. It asks you before it connects. If you have 1.0.0, [install the new version over it](docs/releases/1.0.2.en.md#update).

You’ll find the [known limits of 1.0](docs/releases/1.0.0.en.md#known-limits) in the release notes.

## Privacy

ARCONTE keeps your projects and conversations on your computer and contains no telemetry. Anything you send to an agent goes to its provider under that provider’s terms. See [what leaves your computer and when](docs/PRIVACY.en.md).

## Build from source

You need Node.js 24.14 or later.

```sh
npm ci
npm run dev
```

| Command | Use |
| --- | --- |
| `npm run check` | Check types. |
| `npm run test:integration` | Run the integration tests. |
| `npm run test:e2e` | Build the app and test the interface with Playwright. |
| `npm run package:win` | Build the installer. Requires Windows and the Visual Studio C++ tools. |

Set `ARCONTE_DATA_DIR` to a test folder to keep development data away from your installation.

| Folder | Contents |
| --- | --- |
| [apps/desktop](apps/desktop/src) | Electron app and React views |
| [packages/core](packages/core/src) | Projects, memory, permissions, copy merging and FORJA |
| [packages/agents](packages/agents/src) | An adapter for each client |
| [packages/contracts](packages/contracts/src) | Shared types |
| [packages/storage](packages/storage/src) | SQLite data |
| [packages/mcp-bridges](packages/mcp-bridges/README.en.md) | Local MCP bridges |
| [packages/arconte-bar](packages/arconte-bar) | Optional Windows bar in C++20 |
| [tests](tests) | Integration, interface and installer tests |

Code comments and most internal documents are in Spanish. Issues and pull requests are welcome in either language.

## Get involved

Read [how to contribute](CONTRIBUTING.en.md). To report a security problem, use the private channel described in [SECURITY.en.md](SECURITY.en.md).

ARCONTE is released under the [MIT license](LICENSE). Dependencies keep [their own licenses](THIRD-PARTY-NOTICES.md). Claude Code, Codex, Antigravity and OpenCode belong to their respective owners. ARCONTE is an independent project.
