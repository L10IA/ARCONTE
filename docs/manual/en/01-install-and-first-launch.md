# 1. Install ARCONTE and open it for the first time

This walkthrough shows how to install ARCONTE Desktop on Windows, complete the first steps from the graphical interface and check the actual status of your agent clients, all without the terminal.

## Per-user installation and keeping your data

1. Run the Windows installer (`ARCONTE-Setup-x64.exe`). It installs into your user profile and doesn't need administrator rights.
2. Under **Shortcuts and top bar**, choose whether you want the top bar for Windows. It's unchecked the first time. Desktop works on its own. If you install the bar, you can open it from Desktop to get alerts and review permissions. Starting with Windows is set up separately.
3. To add or remove the bar, quit the bar and ARCONTE, run the installer again and change the checkbox. You can use the same version. When you update, the installer keeps your previous choice. If you remove the bar, its own Windows startup entry is removed too.
4. By default, ARCONTE keeps your tasks, projects, conversations and settings when you update or uninstall. Review any data deletion option before you confirm it.
5. Open **ARCONTE** from the Start menu or the desktop shortcut. If a window is already open, the single-instance lock prevents duplicate processes from running against the same local stores.

## Keep ARCONTE up to date

The first time, ARCONTE asks whether you want it to check for new versions. If you accept, it asks GitHub once a day. GitHub sees your IP address and receives nothing from your projects. You can change this in **Settings → Updates**, where you'll also find **Check now**.

1. When there is a new version, a notice appears with **Update**, **See what's new** and **Later**. Nothing is installed unless you click.
2. When you click **Update**, ARCONTE downloads the installer, verifies that it's the published one, saves a backup of its data and closes. Team conversations aren't part of that backup. The installer doesn't touch them.
3. If agents are working, ARCONTE doesn't close. Wait for them to finish and click **Install**.
4. The installer opens on screen. If other programs use ARCONTE through MCP, it will ask you to close them.
5. When you open it again, ARCONTE says whether the update finished. If it didn't, you can retry or go to the download page.

Windows may warn about the installer or block it, because it isn't digitally signed yet. If it's blocked, you keep your current version.

## First launch in the chat

ARCONTE opens the **chat** with **Getting started**: connect an agent with its button, choose a folder and write what you need. One agent is enough. Choosing a folder opens its chat, where the agent can read, write and run things in its own copy. With **No project** you only chat. To return to a conversation, click it in the sidebar or open **History**.

To add another folder, open the project menu and click **Add a project**. With **Organize projects** you can hide, rename or pin the ones you have.

In a narrow window, click **Menu** to see the sections. In **Home** you'll find **Your workspace** and the welcome guide.

1. **Six-step tour (`How ARCONTE works`).** The guide appears the first time you open Home. You can open a module and come back to the same step. In a narrow window, the **Choose tour step** selector lets you jump to any step. Use **Close guide** to leave early or **Finish tour** when you're done. You can open it again from Home with **View welcome tour**.
   - **Welcome** offers three paths. **Ask a model** and **Delegate to an agent** open the chat. **Note a task** saves a to-do on your computer. When you return to Home, you can pick up at the same step.
   - **First assignment** shows each agent's status and lets you connect its account right there. From there you can open the chat, Connections or Team.
   - In **Bring your work**, click **Migrate conversations and projects** and confirm with **Import histories**. ARCONTE builds a local index of the Codex, Claude Code, Antigravity, OpenCode and Gemini CLI conversations it recognizes. If it finds folders, review the suggestions and check the ones you want to register. Click **Save selection** or **Only keep histories**. If you moved files, use **Choose location manually**. You can review the links in **Organization → Context memory**.
   - In **Bring your work**, **Migrate skills** and **Migrate plugins** open the extension review. You can choose what to import and where to use it, close it with **Done** and import the other category before you continue. [Using the library](03-memory-and-histories.md#skills-and-plugins)
   - **LIENZO and FORJA** takes you to the creative studio or the capability workshop. Before you use them, check what data the connectors receive and whether they incur charges.
   - **Permissions** explains how to review a request, authorize it just once or reject it. You can jot down a question in the Side chat without sending it to the agent.
   - **Continuity** shows where to find agreements and deliveries. From there you can open Organization, check backups and set up the ARCONTE Bar's Local bridge.

## Learning inside each product

Below Recent you'll find **LIENZO** in blue and **FORJA** in red. In narrow windows they're in the header. In each product you can choose **Start** or **Not now**. Each guide keeps its own decision.

- In [LIENZO](08-flows-and-coordinated-deliveries.md) you'll design a screen, connect it to another one and try the walkthrough.
- In [FORJA](07-capabilities-in-forja.md) you'll practice with a CSV-to-JSON conversion brief and check what's still missing before the tool can be tested.

Click **Pause** or press **Esc** while the guide has focus. Use **Resume** to continue. If you hid it, open **Help → This product's guide**. Once you've completed it, **Repeat guide** takes you back to the beginning. Your progress remembers the step and its state. When you come back, check which project is selected and save your work separately. If local storage isn't available, a notice explains that your progress will only be kept for the current session.

## Appearance, ARCONTE Bar and local tasks

- **Appearance:** in the top right of the bar, choose `Match Windows`, `Light` or `Dark`. With `Match Windows`, the interface follows the Windows light/dark theme and high-contrast colors.
- **ARCONTE Bar** connects Desktop to the strip at the top of your Windows screen. If the Bar is already running on its own, choose **Connect to ARCONTE**. Open **Activity** to reply in the same chat or review a permission request. The bell and **Ctrl+Alt+N** show alerts. See [Bar alerts and permissions](09-monitoring-alerts-and-shutdown.md).
- **New local task:** type a title in the **New local task** form and click **Save task**. Tasks are stored locally in SQLite, and you can open, complete, rename, search or delete them from **Local tasks**.
- Open **Help** in the top bar to see the steps and shortcuts for the current section. Expand **See the 9 quick guides** to read their summaries, and press **Escape** to close help.

## If Codex is connected and the assignment doesn't start

A Codex profile can include global instructions in an `AGENTS.md` file outside the folder you chose. If the client reports that it will use those external instructions, ARCONTE stops the assignment without sending it. You may still be signed in.

Open the chat and click **Pair Codex** at the top. Choose which instructions you want to share, save the selection and connect your account. ARCONTE will use that Codex session in the chat, teams, EGM stages, LIENZO 1.1 and images. Your usual profile stays untouched. The instructions you choose only go with chat messages.

If you change your instructions file later, ARCONTE stops Codex assignments until you review the selection. See [Commands and extensions](03-memory-and-histories.md#commands-and-extensions). Don't copy credentials between profiles or broaden the project's permissions to clear the warning.

## If Windows shows a warning when you install

ARCONTE 1.0 isn't digitally signed, so SmartScreen may say "Windows protected your PC". Before you go on, [compare your download's hash](../../CODE_SIGNING_POLICY.en.md#check-a-download) with the published one. If it matches, click **More info**, then **Run anyway**. If it doesn't, delete the file. Don't turn off any Windows protection.

## Current scope and partial or pending features

ARCONTE doesn't sign you in to Claude Code, Codex or other clients. Sign in to each one with your own account. The [known limits](../../releases/1.0.0.en.md#known-limits) are in the release notes.

---

Back to the [manual index](README.md) · See the [requirements traceability](../../plans/requirements-traceability.md)
