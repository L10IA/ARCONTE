# ARCONTE privacy

[Español](PRIVACY.md) · In effect since version 1.0.1

**This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.** ARCONTE contains no telemetry, analytics or automatic error reports. It doesn’t need an ARCONTE account.

## What stays on your computer

Projects, conversations, tasks, permissions, designs and preferences are kept in your Windows profile, under `%LOCALAPPDATA%\ARCONTE`. API keys you add and chat drafts are encrypted with Windows data protection, which is tied to your user account. If you keep work in a synced folder, the service you chose will sync it.

Uninstalling ARCONTE keeps your data. To erase it, delete that folder after uninstalling.

## What leaves your computer and when

| Destination | When | What is sent |
| --- | --- | --- |
| The provider of the agent you choose, through its own client (Claude Code, Codex, Antigravity, OpenCode and other compatible clients) | When you send a message or authorize a task | Your message, the context you approve and whatever the agent reads from the project |
| A model connected via API | When you authorize a request | The approved text, using your own key |
| MCP servers you connect | When you use them, or an agent does with your permission | The data in that request |
| LIENZO connectors (Figma, Canva, Higgsfield and ElevenLabs) | When you connect them and import or generate something | Your authorization and the data in that request |
| ARCONTE Bar, an optional component | If you turn on the feature | A usage lookup sent to Anthropic with your Claude Code session, a read of your Google calendar through the private link you paste, and an image download when you paste its link |
| GitHub, to check for new versions | If you accept the daily check, click **Check now** or click **Update** | The request for the version notice and, when you update, for the installer. GitHub sees your IP address. No cookies, identifiers or project data are sent |

Each client is a separate program with its provider’s own terms, data retention and telemetry. ARCONTE can’t change that. Check those policies before you use sensitive information.

An agent can run commands that connect to the internet if you allow it. Codex can read files on your computer outside the project folder.

## When ARCONTE checks for new versions

ARCONTE asks you once and checks nothing until you answer. You can change your answer in **Settings → Updates**. Nothing is downloaded or installed unless you click.

## When you download

GitHub serves the installer under [its privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement). Website privacy is explained at [getarconte.com](https://getarconte.com/en/).

## Questions and changes

Changes to this document stay in the repository history. To ask a question, use the [contact page](https://getarconte.com/en/contact/).
